import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from '../../site/tests/student-telegram-fixture.ts';
import {createService, readConfig, TICK_PATH} from '../index.mjs';

test('unattended service timer sends each due student goal, including an invited student, once across signed wakes', {timeout: 65000}, async t => {
  const networkFetch = globalThis.fetch;
  const fixture = await studentTelegramFixture();
  t.after(fixture.close);
  const {POST} = await import('../../site/app/api/[...path]/route.ts');
  // Align the application clock with an imminent due minute. Timers and HTTP use real elapsed time.
  const realNow = Date.now;
  const start = realNow();
  const anchor = Date.parse('2026-11-25T12:59:49Z');
  Date.now = () => anchor + realNow() - start;
  t.after(() => {Date.now = realNow;});
  const secret = 'fixture-only-unattended-scheduler-secret';
  Object.assign(env, {SCHEDULER_SECRET: secret, SERVICE_TICKS_ENABLED: 'true'});
  const path = '/api/student-workspace/study-goals';
  async function goalApi(actor, body) {
    const response = await fixture.request(actor, path, body ? 'POST' : 'GET', body);
    assert.equal(response.status, 200);
    return response.json();
  }
  async function createGoal(actor, title, enable) {
    const review = await goalApi(actor, {operation: 'review', title, nextStep: 'Review the lecture notes',
      schedule: {type: 'daily', time: '13:00'}, timeZone: 'Europe/London', tone: 'gentle'});
    const goal = await goalApi(actor, {operation: 'confirm', token: review.token});
    if (enable) await goalApi(actor, {operation: 'enableTelegram', id: goal.id, version: goal.version});
    return goal.id;
  }
  await fixture.link('student-a', 101);
  await fixture.link('student-b', 202);
  const invited='student-from-invite',invitePath='/api/student-workspace/invitation';
  const issued=await fixture.request('private-owner','/api/student-invitations','POST',{operation:'create',email:invited+'@example.test'});
  assert.equal(issued.status,200);
  const {code}=await issued.json();
  const accepted=await fixture.request(invited,invitePath,'POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
  assert.equal(accepted.status,200);
  await fixture.link(invited,303);
  const preferencesPath='/api/student-workspace/notification-preferences';
  const initialPreferences=await (await fixture.request('student-a',preferencesPath)).json();
  const quietHours={start:'22:00',end:'07:00'};
  const preferenceWrite=await fixture.request('student-a',preferencesPath,'POST',{
    ...initialPreferences,timeZone:'Europe/London',quietHours,
  });
  assert.equal(preferenceWrite.status,200);
  const savedPreferences=await preferenceWrite.json();
  const algebra = await createGoal('student-a', 'Private algebra', true);
  const nextStepGoal = await createGoal('student-a', 'Private next-step review', true);
  const history = await createGoal('student-b', 'Private history', true);
  const invitedGoal = await createGoal(invited, 'Invited student physics', true);
  await createGoal('student-a', 'Web only biology', false);
  Object.assign(env,{GROUP_COORDINATION_PREVIEW:'pilot',GROUP_COORDINATION_PILOT_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GROUP_TELEGRAM_PARTICIPANTS:'["student-b"]'});
  const groupPath='/api/group-coordination';
  const created=await (await fixture.request('student-a',groupPath,'POST',{title:'Confidential group'})).json();
  const board=groupPath+'/'+created.id;
  async function act(actor,input){
    const current=await (await fixture.request(actor,board)).json();
    const r=await fixture.request(actor,board,'POST',{...input,revision:current.revision,...(input.operation==='set-telegram-notices'?{binding:current.telegramDestination.version}:{})});
    assert.equal(r.status,200);
  }
  await act('student-a',{operation:'invite',participant:'student-b'});
  await act('student-b',{operation:'join'});
  const slot=Date.parse('2026-11-26T15:00:00Z');
  for(const actor of ['student-a','student-b'])await act(actor,{operation:'share-availability',start:slot,end:slot+3600000});
  await act('student-b',{operation:'set-plan-notices',enabled:true});
  await act('student-b',{operation:'set-telegram-notices',enabled:true});
  await act('student-a',{operation:'propose-plan',title:'Private board proposal',start:slot,end:slot+1800000});
  assert.equal(fixture.sends.length, 0);
  const responses = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      assert.equal(incoming.url, TICK_PATH);
      assert.equal(incoming.method, 'POST');
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request('http://127.0.0.1' + incoming.url,
        {method: incoming.method, headers: incoming.headers, body: Buffer.concat(chunks)});
      const response = await POST(request);
      responses.push(response.status);
      outgoing.writeHead(response.status, {'content-type': 'application/json'}).end(await response.text());
    } catch {
      outgoing.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const directory = await mkdtemp(join(tmpdir(), 'oron-timer-fixture-'));
  const config = readConfig({ENABLED: 'true', ORON_ALLOW_HTTP_FIXTURE: 'true',
    ORON_SITE_URL: 'http://127.0.0.1:' + server.address().port, ORON_SCHEDULER_SECRET: secret,
    ORON_AUTOMATION_ID: 'student-timer-fixture', ORON_STATE_FILE: join(directory, 'state.json'),
    ORON_TICK_INTERVAL_MS: '15000'});
  assert.deepEqual(config.problems, []);
  const service = createService(config, {fetchImpl: networkFetch, log() {}});
  try {
    await service.start();
    const deadline = realNow() + 55000;
    while (service.health().ticks < 2 && realNow() < deadline) await delay(150);
  } finally {
    await service.stop();
    await new Promise(resolve => server.close(resolve));
  }
  assert.deepEqual(responses, [200, 200]);
  assert.equal(service.health().failures, 0);
  const groupAlerts=fixture.sends.filter(send=>send.text.includes('group boards'));
  assert.deepEqual(groupAlerts.map(send=>send.chatId),['202']);
  assert.doesNotMatch(groupAlerts[0].text,/Confidential|proposal|student-|15:00/i);
  const member=await (await fixture.request('student-b',board)).json();
  assert.equal(member.notices[0].delivery,'sent');
  const goalSends=fixture.sends.filter(send=>!groupAlerts.includes(send));
  assert.deepEqual(goalSends.map(send => send.chatId).sort(), ['101', '101', '202', '303']);
  assert.match(goalSends.find(send => send.chatId === '101'&&send.text.includes('Private algebra')).text, /Private algebra/);
  const nextStepAlert=goalSends.find(send=>send.chatId==='101'&&send.text.includes('Private next-step review'));
  assert.ok(nextStepAlert);
  assert.match(goalSends.find(send => send.chatId === '202').text, /Private history/);
  assert.match(goalSends.find(send => send.chatId === '303').text, /Invited student physics/);
  assert.doesNotMatch(JSON.stringify(fixture.sends), /Web only biology/);
  for (const [student, id] of [['student-a', algebra], ['student-b', history], [invited, invitedGoal]]) {
    const {goals} = await goalApi(student);
    const latest = goals.find(goal => goal.id === id).telegram.latest;
    assert.equal(latest.status, 'sent');
    assert.equal(latest.sourcePath, TICK_PATH);
    assert.equal(latest.scheduledFor, Date.parse('2026-11-25T13:00:00Z'));
    assert.ok(latest.messageId);
    const stored = fixture.sqlite.prepare("SELECT json_extract(data,'$.telegram.latest.schedulerCredential') AS evidence FROM records WHERE id=?").get(id);
    const evidence = JSON.parse(stored.evidence);
    assert.equal(evidence.caller.automationId, 'student-timer-fixture');
    assert.match(evidence.requestNonce, /^[a-f0-9]{32}$/);
  }
  const readGoal=async actor=>(await goalApi(actor)).goals.find(goal=>goal.id===nextStepGoal);
  const beforeReview=await readGoal('student-a');
  assert.equal(beforeReview.telegram.latest.status,'sent');
  const alertMessageId=beforeReview.telegram.latest.messageId;
  const botParent={message_id:alertMessageId,chat:{id:101,type:'private'},from:{id:123456,is_bot:true}};
  const replyTo=async(chat,text,parent,id,extra={})=>{
    const update=fixture.update(chat,text,id);
    update.message.reply_to_message=parent;
    Object.assign(update.message,extra);
    return fixture.hook(update);
  };
  const reviewUpdateId=69001;
  assert.equal((await replyTo(101,'change my next step to Read two pages',botParent,reviewUpdateId)).status,200);
  const reviewText=fixture.sends.at(-1).text;
  assert.match(reviewText,/^Review your next step for “Private next-step review”/);
  const confirmCode=/confirm next step ([a-f0-9]{8})/i.exec(reviewText)?.[1];
  const cancelCode=/cancel next step ([a-f0-9]{8})/i.exec(reviewText)?.[1];
  assert.ok(confirmCode,'the review provides a short confirmation code');
  assert.equal(cancelCode,confirmCode,'confirm and cancel use the same review code');
  const unchanged=await readGoal('student-a');
  assert.equal(unchanged.nextStep,beforeReview.nextStep,'a proposal does not edit the saved step');
  assert.equal(unchanged.version,beforeReview.version,'a proposal does not revise the goal');
  assert.deepEqual(unchanged.schedule,beforeReview.schedule);
  assert.equal(unchanged.tone,beforeReview.tone);
  assert.equal(unchanged.nextDueAt,beforeReview.nextDueAt);
  assert.deepEqual(unchanged.telegram.latest,beforeReview.telegram.latest);

  const rejected=[
    await replyTo(101,'confirm next step '+confirmCode,{...botParent,message_id:alertMessageId+700},69002),
    await replyTo(101,'confirm next step '+confirmCode,botParent,69003,{forward_from:{id:101}}),
    await replyTo(202,'confirm next step '+confirmCode,botParent,69004),
    await replyTo(101,'confirm next step deadbeef',botParent,69005),
  ];
  assert.deepEqual(rejected.map(result=>result.status),[200,200,200,200]);
  const afterRejected=await readGoal('student-a');
  assert.equal(afterRejected.nextStep,beforeReview.nextStep);
  assert.equal(afterRejected.version,beforeReview.version);
  assert.deepEqual(afterRejected.telegram.latest,beforeReview.telegram.latest);

  assert.equal((await replyTo(101,'confirm next step '+confirmCode,botParent,69006)).status,200);
  assert.equal(fixture.sends.at(-1).chatId,'101');
  assert.equal(fixture.sends.at(-1).text,'Saved your new next step. Your regular check-ins stay on schedule.');
  const confirmed=await readGoal('student-a');
  assert.equal(confirmed.nextStep,'Read two pages');
  assert.notEqual(confirmed.version,beforeReview.version);
  assert.deepEqual(confirmed.schedule,beforeReview.schedule);
  assert.equal(confirmed.tone,beforeReview.tone);
  assert.equal(confirmed.nextDueAt,beforeReview.nextDueAt);
  assert.deepEqual(confirmed.telegram.latest,beforeReview.telegram.latest,'the delivered alert receipt remains attached to the edited goal');
  assert.deepEqual((await fixture.request('student-a',preferencesPath).then(response=>response.json())).quietHours,quietHours);

  const due = Date.parse('2026-11-25T13:00:00Z');
  const replies = [
    {actor: 'student-a', chat: 101, goal: algebra, text: 'step done', status: 'completed'},
    {actor: 'student-b', chat: 202, goal: history, text: 'defer this step', status: 'deferred'},
    {actor: invited, chat: 303, goal: invitedGoal, text: 'step done', status: 'completed'},
  ];
  for (const [index, {actor, chat, goal, text, status}] of replies.entries()) {
    const current = (await goalApi(actor)).goals.find(item => item.id === goal);
    assert.equal(current.stepOccurrence, due);
    const update = fixture.update(chat, text, 68000 + index);
    const reply = {...update, message: {...update.message, reply_to_message: {
      message_id: current.telegram.latest.messageId, chat: {id: chat, type: 'private'}, from: {id: 123456, is_bot: true},
    }}};
    const before = fixture.sends.length, submittedAt = Date.now();
    assert.equal((await fixture.hook(reply)).status, 200);
    assert.equal((await fixture.hook(reply)).status, 200);
    assert.deepEqual(fixture.sends.slice(before).map(send=>send.chatId), [String(chat)]);
    const recorded = (await goalApi(actor)).goals.find(item => item.id === goal);
    assert.equal(recorded.lastStepOutcome.status, status);
    assert.equal(recorded.lastStepOutcome.scheduledFor, due);
    assert.ok(recorded.lastStepOutcome.recordedAt >= submittedAt && recorded.lastStepOutcome.recordedAt <= Date.now());
    assert.equal(recorded.status, 'active');
    assert.equal(recorded.nextDueAt, due + 86400000);
  }
});
