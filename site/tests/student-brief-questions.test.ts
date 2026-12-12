import assert from 'node:assert/strict';
import test from 'node:test';
import {googleFixture} from './student-google-calendar-fixture.ts';

const {attentionQuestion}=await import('../lib/oron/student-attention-brief.ts');
const local={calendar:false,gmail:false};
test('student schedule language is day-specific with no implicit account read',()=>{
 for(const prompt of ['What needs my attention?', 'Can you show me my schedule today?', 'Give me my daily brief', 'What’s on my calendar?', 'What have I got on today?', 'How’s my day looking?', "What's my day looking like today?", 'Show me my timetable today'])
  assert.deepEqual(attentionQuestion(prompt),{day:'today',...local},prompt);
 for(const prompt of ['What does tomorrow look like?', 'What do I have on tomorrow?', 'What’s on my schedule tmr?', 'Tomorrow’s agenda', 'What needs my attention tomorrow?', 'Can I get my brief for tomorrow?', 'What classes do I have tomorrow?', 'What have I got tomorrow?'])
  assert.deepEqual(attentionQuestion(prompt),{day:'tomorrow',...local},prompt);
});

test('explicit primary Calendar and Inbox requests only read the named sources',()=>{
 for(const prompt of ['Show me my Google Calendar for tomorrow', "What’s on my Google Calendar tomorrow?", 'Check Google Calendar tomorrow'])
  assert.deepEqual(attentionQuestion(prompt),{day:'tomorrow',calendar:true,gmail:false},prompt);
 for(const prompt of ['Show my brief today with Gmail', "What’s in my Gmail inbox?", 'Check my recent Gmail headers'])
  assert.deepEqual(attentionQuestion(prompt),{day:'today',calendar:false,gmail:true},prompt);
 for(const prompt of ['Show my schedule tomorrow with Google Calendar and Gmail','What needs my attention tomorrow, including Gmail and Google Calendar?', 'Show me tomorrow’s agenda with my Gmail inbox & Google Calendar'])
  assert.deepEqual(attentionQuestion(prompt),{day:'tomorrow',calendar:true,gmail:true},prompt);
 for(const prompt of ['remind me to check Gmail','I promised Maya I would check my Google Calendar','Show my schedule and send it to Mia','Show my schedule without Gmail', 'Show my calendar today and tomorrow','What is on my calendar next week?', 'What’s on my schedule today with Gmail and delete it', 'What do I have?', 'What is Google Calendar?', 'What is a calendar with Gmail?', 'What is Google Calendar with Gmail?', 'What is a schedule?', 'Google Calendar', 'Forward my agenda to Iris', 'what is on my calendar today with gmail or calendar', 'show me my gmail password', 'What should I do tomorrow?', 'Read the body of my email', 'What do I owe Sam?'])
  assert.equal(attentionQuestion(prompt),null,prompt);
});

test('brief refresh is limited to the original day and accepted source flags',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a']);
 const chat='/api/student-workspace/chat',send=(body:object)=>f.request('student-a',chat,'POST',body);
 await f.connect('student-a','date-bound');
 const body={operation:'refresh-brief',day:'tomorrow',date:'2000-01-01',timeZone:'UTC',calendar:true,gmail:true};
 for(const bad of [{...body,actor:'student-b'},{...body,day:'yesterday'},{...body,calendar:'true'},{...body,timeZone:'GMT+8'},{...body,body:true}])
  assert.equal((await send(bad)).status,400);
 assert.equal((await send(body)).status,409);
 assert.equal(f.calls.filter(c=>c.path.endsWith('/events')).length,0);assert.equal(f.mailCalls.length,0);
});

test('a calendar outage, day rollover and revoked access cannot produce a misleading schedule',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a']);
 const actor='student-a',chat='/api/student-workspace/chat';
 await f.connect(actor,'outage-012345');
 const send=()=>f.request(actor,chat,'POST',{operation:'send',requestId:crypto.randomUUID(),text:"What's on my Google Calendar today?",timeZone:'UTC'});
 f.atEvents(async()=>{throw new Error('provider outage');});
 const failed=await send();assert.equal(failed.status,200);
 const fallback=await failed.json() as {attentionBrief:{googleCalendar:{state:string};gmail:{state:string}}};
 assert.deepEqual(fallback.attentionBrief.googleCalendar,{state:'unavailable'});
 assert.deepEqual(fallback.attentionBrief.gmail,{state:'not-enabled'});
 let now=new Date().setUTCHours(23,59,59,999);
 t.mock.method(Date,'now',()=>now);
 f.atEvents(async()=>{now++;});
 const stale=await send();assert.equal(stale.status,409);assert.doesNotMatch(await stale.text(),/Seminar|outage-012345/);
 let revoked=0;
 f.atEvents(async()=>{
  revoked=(await f.request('private-owner','/api/student-workspace-access','POST',{actor,active:false,generation:null})).status;
 });
 const denied=await send();assert.equal(revoked,200);
 assert.equal(denied.status,404);assert.doesNotMatch(await denied.text(),/Seminar|outage-012345/);
});
