import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';
import type {StudentDayResult} from '../lib/oron/student-reminder-brief.ts';
const one='student-a',two='student-b',path='/api/student-workspace/calendar-import',day='/api/student-workspace/day';
const ics=(items:string[],method='PUBLISH')=>['BEGIN:VCALENDAR','VERSION:2.0','METHOD:'+method,...items,'END:VCALENDAR'].join('\r\n');
const event=(lines:string[])=>['BEGIN:VEVENT',...lines,'END:VEVENT'].join('\r\n');
const regular=(id:string,title:string,seq:number,start='20261127T091530Z',end='20261127T095500Z')=>event(['UID:'+id,'DTSTAMP:20261126T153000Z','SEQUENCE:'+seq,'SUMMARY:'+title,'DTSTART:'+start,'DTEND:'+end]);
type Review={token:string;skipped:number;events:{title:string;cancelled:boolean;start:number;end:number;index:number}[]};
function setup(t:{after:(f:()=>void)=>void}){
 const f=studentFixture();t.after(f.close);f.allowGoals([one,two]);
 const old=Date.now;Date.now=()=>Date.parse('2026-11-26T12:00:00Z');t.after(()=>{Date.now=old;});
 const op=async<T>(actor:string,b:object)=>{const r=await f.request(actor,path,'POST',b);return {status:r.status,data:await r.json() as T};};
 const review=(actor:string,raw:string,file='timetable.ics',timeZone='Europe/London')=>op<Review>(actor,{operation:'review',file,ics:raw,timeZone});
 const apply=(actor:string,r:Review,selected:number[])=>op(actor,{operation:'confirm',token:r.token,selected});
 const brief=async(actor:string,zone='Europe/London',which='tomorrow')=>(await (await f.request(actor,day+'?'+new URLSearchParams({zone,day:which}))).json()) as StudentDayResult;
 return {...f,op,review,apply,brief};
}
test('review only selected original occurrences, enforce revision/cancellation and isolate imports from owner and other students',async t=>{
 const f=setup(t);
 const first=regular('lab','Materials\\, seminar',1),second=regular('private','Private language tutorial',0);
 const r=await f.review(one,ics([first,second]));assert.equal(r.status,200);assert.equal(r.data.events[0].title,'Materials, seminar');
 assert.ok(!(await f.brief(one)).message.includes('Materials'));
 assert.equal((await f.apply(two,r.data,[0])).status,409);assert.equal((await f.apply(one,r.data,[9])).status,400);
 assert.equal((await f.apply(one,r.data,[0])).status,200);
 const agenda=await f.brief(one);
 assert.match(agenda.message,/09:15 · Imported calendar · Materials, seminar \(timetable.ics\)/);
 assert.match(agenda.message,/Live Google Calendar is not connected/);
 assert.doesNotMatch(agenda.message,/language tutorial/);assert.doesNotMatch((await f.brief(two)).message,/Materials/);
 assert.equal((await f.review('private-owner',ics([first]))).status,404);
 const replaced=await f.review(one,ics([regular('lab','Revised lab',2)]));await f.op(one,{operation:'cancel',token:replaced.data.token});
 assert.match((await f.brief(one)).message,/Materials/);
 const updated=await f.review(one,ics([regular('lab','Revised lab',2)]));await f.apply(one,updated.data,[0]);
 const stale=await f.review(one,ics([first]));assert.equal(stale.data.events.length,0);
 const canceled=await f.review(one,ics([event(['UID:lab','SEQUENCE:2'])],'CANCEL'));
 assert.equal(canceled.data.events[0].title,'Revised lab');assert.equal(canceled.data.events[0].cancelled,true);
 await f.apply(one,canceled.data,[0]);assert.doesNotMatch((await f.brief(one)).message,/Revised lab|Materials/);
 const replay=await f.review(one,ics([regular('lab','Conflicting same-sequence event',2)]));assert.equal(replay.data.events.length,0);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-calendar*'").all()),/Materials|Private language|Revised lab/);
});
test('all-day semantics are date-only; UTC, floating and TZID events retain real local times and ignore nested alarms',async t=>{
 const f=setup(t);
 const allDay=event(['UID:field-day','SUMMARY:Field day','DTSTART;VALUE=DATE:20261127','DTEND;VALUE=DATE:20261128']);
 const local=event(['UID:tokyo','SUMMARY:Tokyo workshop','DTSTART;TZID=Asia/Tokyo:20261127T081500','DTEND;TZID=Asia/Tokyo:20261127T093000','BEGIN:VALARM','SUMMARY:Do not display this alarm','ATTACH:https://invalid.example/alarm','END:VALARM']);
 const floating=event(['UID:float','SUMMARY:Local studio','DTSTART:20261127T091500','DTEND:20261127T091530']);
 const series=event(['UID:series','SUMMARY:Daily training','DTSTART:20261127T090000Z','RRULE:FREQ=DAILY']);
 const bad=event(['UID:bad','SUMMARY:Unknown zone','DTSTART;TZID=Made/Up:20261127T170000']);
 const review=(await f.review(one,ics([allDay,local,floating,series,bad]),'my-events.ics','America/New_York')).data;
 assert.equal(review.skipped,2);assert.equal(review.events.length,3);
 assert.equal(review.events[2].end-review.events[2].start,30000);
 await f.apply(one,review,[0,1,2]);const utc=await f.brief(one,'UTC','today');assert.match(utc.message,/23:15 · Imported calendar · Tokyo workshop/);assert.doesNotMatch(utc.message,/Field day/);
 const ny=await f.brief(one,'America/New_York');assert.match(ny.message,/All day · Imported calendar · Field day/);assert.match(ny.message,/09:15 · Imported calendar · Local studio/);assert.doesNotMatch(ny.message,/Do not display|Unknown zone|Daily training/);
});
test('revocation/restoration fences stale previews; malformed and incomplete input remains inert',async t=>{
 const f=setup(t);const file=ics([regular('a','Exam',0)]);
 const review=await f.review(one,file);
 await f.request('private-owner','/api/student-workspace-access','POST',{actor:one,active:false,generation:null});
 assert.equal((await f.apply(one,review.data,[0])).status,404);
 const generation=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-workspace-access:*'").get()?.value;
 await f.request('private-owner','/api/student-workspace-access','POST',{actor:one,active:true,generation});assert.equal((await f.apply(one,review.data,[0])).status,409);
 assert.equal((await f.review(one,file+'\r\n'+file)).status,400);
 assert.equal((await f.review(one,'x'.repeat(65_000))).status,400);
 const invalid=ics([regular('b','Invalid date',0,'20260230T080000Z','20260230T090000Z')]);
 assert.equal((await f.review(one,invalid)).data.skipped,1);
});
type ForgetReview={token:string;active:number;cancellations:number;files:string[]};
test('forget reviews the exact student snapshot, cancels pending imports and keeps other students’ calendars',async t=>{
 const f=setup(t),original=ics([regular('exam','First exam',1)]);
 const a=await f.review(one,original,'Algebra.ics'),b=await f.review(two,ics([regular('exam','Other exam',1)]),'History.ics');
 await f.apply(one,a.data,[0]);await f.apply(two,b.data,[0]);
 const version=(await f.brief(one)).calendarVersion;
 const removal=(actor:string,v=version)=>f.op<ForgetReview>(actor,{operation:'reviewForget',version:v});
 const finish=(actor:string,token:string,confirm=true)=>f.op(actor,{operation:confirm?'confirmForget':'cancelForget',token});
 const pending=await f.review(one,ics([regular('extra','Unconfirmed exam',1)]),'Pending.ics');
 assert.equal((await removal(two)).status,409);assert.equal((await removal('private-owner')).status,404);
 const review=await removal(one);assert.equal(review.status,200);
 assert.deepEqual([review.data.active,review.data.cancellations,review.data.files],[1,0,['Algebra.ics']]);
 assert.equal((await f.apply(one,pending.data,[0])).status,409);assert.equal((await finish(two,review.data.token)).status,409);
 assert.equal((await f.op(one,{operation:'confirm',token:review.data.token,selected:[0]})).status,409);
 assert.match((await f.brief(one)).message,/First exam/);
 assert.equal((await finish(one,review.data.token,false)).status,200);assert.equal((await f.brief(one)).calendarVersion,version);
 const replaced=await removal(one);
 const update=await f.review(one,ics([regular('exam','Moved exam',2)]),'Revised.ics');await f.apply(one,update.data,[0]);
 assert.equal((await finish(one,replaced.data.token)).status,409);assert.equal((await removal(one)).status,409);
 const changed=await f.brief(one);assert.match(changed.message,/Moved exam/);
 const last=await removal(one,changed.calendarVersion);
 assert.deepEqual(last.data.files,['Revised.ics']);assert.equal((await finish(one,last.data.token)).status,200);
 const after=await f.brief(one);assert.equal(after.calendarVersion,null);assert.match(after.message,/student calendar is not connected/);assert.doesNotMatch(after.message,/Moved exam|First exam|Revised/);
 assert.match((await f.brief(two)).message,/Other exam \(History.ics\)/);
 const marker=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-calendar:*' AND json_extract(value,'$.forgotten')=1").get();
 assert.deepEqual(Object.keys(JSON.parse(String(marker?.value))).sort(),['forgotten','version']);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key GLOB 'student-calendar-review:*'").get()?.n,0);
 assert.equal((await finish(one,last.data.token)).status,409);assert.equal((await f.apply(one,update.data,[0])).status,409);
 const again=await f.review(one,original,'Algebra.ics');assert.equal((await f.apply(one,again.data,[0])).status,200);
 assert.match((await f.brief(one)).message,/First exam/);
});
test('snapshot changes during confirmation fence the forget write',async t=>{
 const f=setup(t),draft=await f.review(one,ics([regular('meeting','Keep this seminar',1)]));
 await f.apply(one,draft.data,[0]);const version=(await f.brief(one)).calendarVersion;
 const review=await f.op<ForgetReview>(one,{operation:'reviewForget',version});let raced=false;
 f.onNext("UPDATE keys SET value=?,updated_at=? WHERE key=? AND json_extract(value,'$.version')=?",()=>{
  raced=true;f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.version',?) WHERE key GLOB 'student-calendar:*'").run('concurrent-commit');
 });
 const saved=await f.op(one,{operation:'confirmForget',token:review.data.token});assert.equal(raced,true);assert.equal(saved.status,409);
 const brief=await f.brief(one);assert.equal(brief.calendarVersion,'concurrent-commit');assert.match(brief.message,/Keep this seminar/);
});
test('a file preview prepared before forgetting cannot repopulate the pending review',async t=>{
 const f=setup(t),first=await f.review(one,ics([regular('deleted','Previously saved',1)]));
 await f.apply(one,first.data,[0]);const {calendarVersion}=await f.brief(one);
 const removal=await f.op<ForgetReview>(one,{operation:'reviewForget',version:calendarVersion});assert.equal(removal.status,200);
 let raced=false;
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?',()=>{
  raced=true;
  // Simulate the other transaction committing a confirmed forget after file parsing.
  f.sqlite.prepare("UPDATE keys SET value=? WHERE key GLOB 'student-calendar:*'").run(JSON.stringify({version:'after-forget',forgotten:true}));
  f.sqlite.prepare("DELETE FROM keys WHERE key GLOB 'student-calendar-review:*'").run();
 });
 const late=await f.review(one,ics([regular('late','Prepared earlier',1)]),'Old preview.ics');
 assert.equal(raced,true);assert.equal(late.status,409);assert.equal((await f.brief(one)).calendarVersion,null);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key GLOB 'student-calendar-review:*'").get()?.n,0);
});

test('a timetable review that expires at the first database write imports nothing',async t=>{
 const f=setup(t),r=await f.review(one,ics([regular('atomic','An expired seminar',1)]));
 assert.equal(r.status,200);
 const cutoff=Date.now()+600_000;
 f.onNext('INSERT INTO keys(key,value,updated_at)',()=>{Date.now=()=>cutoff;});
 assert.equal((await f.apply(one,r.data,[0])).status,409);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key GLOB 'student-calendar:*'").get()?.n,0);
});

test('a forget review expiring at the write keeps the confirmed timetable intact',async t=>{
 const f=setup(t),r=await f.review(one,ics([regular('keep','Keep this tutorial',1)]));
 assert.equal((await f.apply(one,r.data,[0])).status,200);
 const version=(await f.brief(one)).calendarVersion;
 const removal=await f.op<{token:string}>(one,{operation:'reviewForget',version});
 assert.equal(removal.status,200);
 const cutoff=Date.now()+600_000;
 f.onNext('UPDATE keys SET value=',()=>{Date.now=()=>cutoff;});
 assert.equal((await f.op(one,{operation:'confirmForget',token:removal.data.token})).status,409);
 assert.match((await f.brief(one)).message,/Keep this tutorial/);
});
