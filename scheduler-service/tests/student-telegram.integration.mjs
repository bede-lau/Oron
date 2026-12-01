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

test('unattended service timer sends each due student goal and one opted-in group alert exactly once across two signed HTTP wake-ups', {timeout: 65000}, async t => {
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
  const algebra = await createGoal('student-a', 'Private algebra', true);
  const history = await createGoal('student-b', 'Private history', true);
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
  assert.deepEqual(goalSends.map(send => send.chatId).sort(), ['101', '202']);
  assert.match(goalSends.find(send => send.chatId === '101').text, /Private algebra/);
  assert.match(goalSends.find(send => send.chatId === '202').text, /Private history/);
  assert.doesNotMatch(JSON.stringify(fixture.sends), /Web only biology/);
  for (const [student, id] of [['student-a', algebra], ['student-b', history]]) {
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
  const due = Date.parse('2026-11-25T13:00:00Z');
  const replies = [
    {actor: 'student-a', chat: 101, goal: algebra, text: 'step done', status: 'completed'},
    {actor: 'student-b', chat: 202, goal: history, text: 'defer this step', status: 'deferred'},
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
