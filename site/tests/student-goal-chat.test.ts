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
