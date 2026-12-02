import assert from 'node:assert/strict';
import test from 'node:test';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
const {studentDeliveryBinding}=await import('../lib/oron/student-telegram.ts');
const {studentGoalChat,purgeExpiredStudentGoalChats}=await import('../lib/oron/student-goal-chat.ts');

const goalsPath='/api/student-workspace/study-goals';
type Goal={id:string;title:string;nextStep:string;status:string};
async function goals(f:Awaited<ReturnType<typeof studentTelegramFixture>>,actor:string) {
  const response=await f.request(actor,goalsPath);
  assert.equal(response.status,200);
  return ((await response.json()) as {goals:Goal[]}).goals;
}

test('a student describes an unfinished commitment through the signed webhook, corrects it and confirms once',async t=>{
  const f=await studentTelegramFixture();t.after(f.close);
  await f.link('student-a',101);await f.link('student-b',102);
  async function say(text:string,expected:RegExp) {
    const before=f.sends.length;
    const update=f.update(101,text);
    const result=await f.hook(update);
    assert.equal(result.status,200);
    assert.equal(f.sends.length,before+1);
    assert.equal(f.sends.at(-1)?.chatId,'101');
    assert.match(f.sends.at(-1)!.text,expected);
    return update;
  }
  await say('I have an unfinished commitment to finish the lab report by tomorrow.',/one small next step/);
  await say('Check my table headings',/daily time/);
  await say('weekly on Tuesday at 6pm Europe/London',/tone/);
  await say('gentle',/private student workspace/);
  const state=String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-goal-chat:*'").get()?.value);
  assert.ok(!state.includes('lab report')&&!state.includes('table headings'));
  await say('change the next step to compare two charts',/compare two charts/);
  assert.equal((await goals(f,'student-a')).length,0);
  const confirmed=await say('confirm goal',/Saved your study goal/);
  const before=f.sends.length;
  assert.equal((await f.hook(confirmed)).status,200);
  assert.equal(f.sends.length,before);
  const saved=await goals(f,'student-a');
  assert.equal(saved.length,1);assert.equal(saved[0].nextStep,'compare two charts');
  assert.equal((await goals(f,'student-b')).length,0);
  assert.ok(f.sends.every(item=>item.chatId==='101'));
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job'").get()?.n,0);
});

test('old chat proofs, expired reviews and explicit cancellation cannot create student goals',async t=>{
  const f=await studentTelegramFixture();t.after(f.close);
  const linked=await f.link('student-a',101);
  const access=await studentWorkspace('student-a');assert.equal(access.mode,'student');
  if(access.mode!=='student')throw new Error('fixture grant missing');
  const binding=await studentDeliveryBinding(access.grant);assert.ok(binding);
  const ask=(id:number,text:string)=>studentGoalChat(access.grant,binding,id,text);
  const start='Help me stick to organic chemistry';
  assert.match(await ask(50001,start)??'',/next step/);
  assert.equal(await ask(50000,'Out-of-order step'),null);
  assert.match(await ask(50002,'cancel goal')??'',/cancelled/);
  assert.equal((await goals(f,'student-a')).length,0);
  assert.match(await ask(50003,start)??'',/next step/);
  assert.equal(await purgeExpiredStudentGoalChats(Date.now()+31*60_000),1);
  assert.match(await ask(50004,'confirm goal')??'',/no pending/);
  assert.match(await ask(50005,start)??'',/next step/);
  const unlinked=await f.channel('student-a',{operation:'unlink',version:linked.version});
  assert.equal(unlinked.status,200);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key GLOB 'student-goal-chat:*'").get()?.n,0);
  await ask(50006,start).catch(()=>null);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key GLOB 'student-goal-chat:*'").get()?.n,0);
  assert.equal((await goals(f,'student-a')).length,0);
});

test('private workout setup through the signed webhook requires a fresh authored review and confirmation',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 await f.link('student-a',101);await f.link('student-b',102);
 const say=async(chat:number,text:string,expected:RegExp,forward=false)=>{
  const update=f.update(chat,text),before=f.sends.length;
  const message=forward?{...update.message,forward_origin:{type:'hidden_user',sender_user_name:'Synthetic forward'}}:update.message;
  assert.equal((await f.hook({...update,message})).status,200);
  assert.equal(f.sends.length,before+1);
  assert.equal(f.sends.at(-1)?.chatId,String(chat));
  assert.match(f.sends.at(-1)!.text,expected);
  return update;
 };

 await say(101,'Set up a workout routine',/say “Set up a workout routine”/,true);
 await say(101,'confirm goal',/no pending goal/);
 await say(101,'Create my workout routine',/What would you like to call/);
 await say(101,'Campus workouts',/one small way/);
 await say(101,'Pack my gym bag',/Which sessions/);
 await say(101,'Monday at 6pm Walk; Monday at 18:30 Lifting',/different weekday/);
 await say(101,'Monday at 6pm Campus walk; Thursday at 07:30 Gym',/Which time zone/);
 await say(101,'Europe/London',/gentle or direct/);
 await say(101,'gentle',/Monday 18:00 · Campus walk\nThursday 07:30 · Gym[\s\S]+confirm goal/);
 assert.deepEqual(await goals(f,'student-a'),[]);
 const pending=String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-goal-chat:*'").get()?.value);
 assert.doesNotMatch(pending,/Campus|gym bag/);

 await say(102,'confirm goal',/no pending goal/);
 await say(101,'confirm goal',/say “Set up a workout routine”/,true);
 assert.deepEqual(await goals(f,'student-a'),[]);
 await say(101,'Still thinking about it',/Reply “confirm goal”/);
 const confirmed=await say(101,'confirm goal',/Saved your workout routine/);
 const count=f.sends.length;
 assert.equal((await f.hook(confirmed)).status,200);
 assert.equal(f.sends.length,count);
 const [saved]=await goals(f,'student-a');
 assert.equal(saved.title,'Campus workouts');
 assert.equal(saved.nextStep,'Pack my gym bag');
 assert.equal((await goals(f,'student-a')).length,1);
 assert.deepEqual(await goals(f,'student-b'),[]);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='job'").get()?.n,0);
});
