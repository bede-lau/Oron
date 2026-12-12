import assert from 'node:assert/strict';
import test from 'node:test';
import {googleFixture,mailApi} from './student-google-calendar-fixture.ts';

const chat='/api/student-workspace/chat';
const a='student-a',b='student-b',mailA='attention-a-111111',mailB='attention-b-222222';
type Fields={task:string;person:string;personState:'named'|'none';date:string;time:string;timeZone:string};
type Source={state:'not-requested'|'not-enabled'|'checked'|'unavailable'|'disconnected';checkedAt?:number;partial?:boolean;events?:{title:string;time:string}[];headers?:{subject:string;from:string;received:string}[]};
type Attention={day:'today'|'tomorrow';date:string;timeZone:string;checkedAt:number;items:{time:string;title:string;kind:string}[];overdue:{task:string;date:string;time:string;timeZone:string}[];googleCalendar:Source;gmail:Source};
type Chat={messages:{id:string;role:'user'|'assistant';text:string}[];review:null|{id:string;stage:'draft'|'ready';expiresAt:number;fields:Fields};attentionBrief?:Attention};

function setup(t:test.TestContext){
 const f=googleFixture();t.after(f.close);f.allowGoals([a,b]);f.enableMail();
 const mailOp=(actor:string,body:object)=>f.request(actor,mailApi,'POST',body);
 const mailStatus=async(actor:string)=>(await (await f.request(actor,mailApi)).json()) as {phase:string;version:string};
 async function mailConnect(actor:string,sub:string){
  const started=await mailOp(actor,{operation:'start'});assert.equal(started.status,200,await started.clone().text());
  const auth=new URL((await started.json() as {url:string}).url),path=f.approvalPath(auth,sub);
  assert.equal((await f.request(actor,path)).status,303);const review=await mailStatus(actor);assert.equal(review.phase,'review');
  assert.equal((await mailOp(actor,{operation:'confirm',version:review.version})).status,200);return (await mailStatus(actor)).version;
 }
 return {...f,mailOp,mailStatus,mailConnect};
}

function send(text:string,timeZone='Europe/London'){return {operation:'send',requestId:crypto.randomUUID(),text,timeZone};}
async function post(f:ReturnType<typeof setup>,actor:string,text:string,timeZone='Europe/London'){
 const response=await f.request(actor,chat,'POST',send(text,timeZone));assert.equal(response.status,200,await response.clone().text());return await response.json() as Chat;
}
async function saveCommitment(f:ReturnType<typeof setup>,fields:Fields){
 const draft=await post(f,a,`Capture a commitment: ${fields.task} by ${fields.date} at ${fields.time} ${fields.timeZone}.`,fields.timeZone);
 assert.equal(draft.review?.stage,'draft');
 const reviewed=await f.request(a,chat,'POST',{operation:'review',reviewId:draft.review!.id,fields});assert.equal(reviewed.status,200,await reviewed.clone().text());
 const ready=await reviewed.json() as Chat;assert.equal(ready.review?.stage,'ready');
 const saved=await f.request(a,chat,'POST',{operation:'confirm',reviewId:ready.review!.id});assert.equal(saved.status,200,await saved.clone().text());
}
function brief(result:Chat){assert.ok(result.attentionBrief,'the regular chat envelope carries only an ephemeral attention brief');return result.attentionBrief;}

test('signed attention prompts select only requested sources, preserve a draft, and isolate both students',async t=>{
 const f=setup(t),calendar=await f.connect(a,'100000000000001001'),mailVersion=await f.mailConnect(a,mailA);
 await f.mailConnect(b,mailB);
 let now=Date.now()+2*86_400_000;t.mock.method(Date,'now',()=>now);const day=(offset:number)=>new Date(now+offset*86_400_000).toISOString().slice(0,10),due=day(4),overdue=day(2);
 await saveCommitment(f,{task:'submit chemistry worksheet',person:'',personState:'none',date:due,time:'09:00',timeZone:'UTC'});
 await saveCommitment(f,{task:'send Maya the outline',person:'Maya',personState:'named',date:overdue,time:'15:00',timeZone:'UTC'});
 now+=3*86_400_000;
 const tomorrow=day(1),today=day(0),later=day(2);
 const draft=await post(f,a,`Capture a commitment: Draft a history essay by ${later} at 16:00 UTC.`,'UTC');assert.equal(draft.review?.stage,'draft');
 const beforeKeys=JSON.stringify(f.sqlite.prepare("SELECT key,value FROM keys WHERE key GLOB 'student-web-chat:*'").all()),beforeWrites=Number(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind IN ('action','workflow-request','workflow-run')").get()?.n??0);

 const local=await post(f,a,'What needs my attention tomorrow?','UTC');const localBrief=brief(local);
 assert.equal(localBrief.day,'tomorrow');assert.equal(localBrief.date,tomorrow);assert.equal(localBrief.timeZone,'UTC');assert.equal(localBrief.checkedAt,now);
 assert.deepEqual(localBrief.items,[{time:'09:00',title:'submit chemistry worksheet',kind:'Reminder'}]);
 assert.deepEqual(localBrief.overdue,[{task:'send Maya the outline',date:overdue,time:'15:00',timeZone:'UTC'}]);
 assert.deepEqual(localBrief.googleCalendar,{state:'not-requested'});assert.deepEqual(localBrief.gmail,{state:'not-requested'});
 assert.deepEqual(local.review,draft.review);assert.deepEqual(local.messages,draft.messages,'a read must not persist another chat turn or disturb its separate review');
 assert.equal(f.calls.filter(call=>call.path.endsWith('/events')).length,0);assert.equal(f.mailCalls.length,0);

 const calendarOnly=brief(await post(f,a,"What’s on my Google Calendar today?",'UTC'));
 assert.equal(calendarOnly.day,'today');assert.equal(calendarOnly.date,today);assert.equal(calendarOnly.googleCalendar.state,'checked');assert.deepEqual(calendarOnly.googleCalendar.events?.map(event=>event.title),['Seminar 100000000000001001']);assert.equal(calendarOnly.gmail.state,'not-requested');assert.equal(f.mailCalls.length,0);
 const gmailOnly=brief(await post(f,a,'Show my brief today with Gmail','UTC'));
 assert.equal(gmailOnly.googleCalendar.state,'not-requested');assert.equal(gmailOnly.gmail.state,'checked');assert.equal(gmailOnly.gmail.headers?.length,3);assert.ok(gmailOnly.gmail.headers?.every(header=>header.from===mailA+'@example.test'));assert.equal(f.contentCalls.length,0);
 const both=brief(await post(f,a,'Show my schedule tomorrow with Google Calendar and Gmail','UTC'));
 assert.equal(both.googleCalendar.state,'checked');assert.equal(both.gmail.state,'checked');assert.equal(both.googleCalendar.events?.[0]?.title,'Seminar 100000000000001001');assert.equal(both.gmail.headers?.[0]?.from,mailA+'@example.test');
 const peer=brief(await post(f,b,'Show my schedule tomorrow with Google Calendar and Gmail','UTC'));
 assert.deepEqual(peer.items,[]);assert.deepEqual(peer.overdue,[]);assert.equal(peer.googleCalendar.state,'disconnected');assert.equal(peer.gmail.state,'checked');assert.ok(peer.gmail.headers?.every(header=>header.from===mailB+'@example.test'));
 assert.equal(JSON.stringify(f.sqlite.prepare("SELECT key,value FROM keys WHERE key GLOB 'student-web-chat:*'").all()),beforeKeys,'questions and source answers remain outside sealed chat history');
 assert.equal(Number(f.sqlite.prepare("SELECT COUNT(*) n FROM records WHERE kind IN ('action','workflow-request','workflow-run')").get()?.n??0),beforeWrites,'attention reads do not create actions or workflows');
 assert.doesNotMatch(JSON.stringify([localBrief,calendarOnly,gmailOnly,both,peer]),/private body|private snippet|fixture-access|fixture-refresh/);
 assert.equal((await f.mailOp(a,{operation:'disconnect',version:mailVersion})).status,200);
 assert.equal((await f.op(a,{operation:'disconnect',version:calendar.version})).status,200);
});

test('source replacement during attention reads returns no stale provider detail and leaves local results intact',async t=>{
 const now=Date.now(),tomorrow=new Date(now+86_400_000).toISOString().slice(0,10);
 const f=setup(t),calendar=await f.connect(a,'100000000000001001'),mail=await f.mailConnect(a,mailA);
 await saveCommitment(f,{task:'finish the lab',person:'',personState:'none',date:tomorrow,time:'10:00',timeZone:'UTC'});
 f.atEvents(async()=>{assert.equal((await f.op(a,{operation:'disconnect',version:calendar.version})).status,200);});
 const calendarChanged=brief(await post(f,a,'Show my schedule tomorrow with Google Calendar','UTC'));
 assert.deepEqual(calendarChanged.items,[{time:'10:00',title:'finish the lab',kind:'Reminder'}]);assert.equal(calendarChanged.googleCalendar.state,'unavailable');assert.equal(calendarChanged.googleCalendar.events,undefined);assert.deepEqual(calendarChanged.gmail,{state:'not-requested'});
 const replacement=await f.connect(a,'100000000000001001');f.atEvents();
 f.atInbox(async()=>{assert.equal((await f.mailOp(a,{operation:'disconnect',version:mail})).status,200);});
 const gmailChanged=brief(await post(f,a,'Show my schedule tomorrow with Google Calendar and Gmail','UTC'));
 assert.equal(gmailChanged.googleCalendar.state,'checked');assert.equal(gmailChanged.googleCalendar.events?.[0]?.title,'Seminar 100000000000001001');assert.equal(gmailChanged.gmail.state,'unavailable');assert.equal(gmailChanged.gmail.headers,undefined);
 assert.doesNotMatch(JSON.stringify(gmailChanged),/attention-a-111111|private body|private snippet|fixture-access/);
 assert.equal((await f.op(a,{operation:'disconnect',version:replacement.version})).status,200);
});
