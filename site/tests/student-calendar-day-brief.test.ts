import assert from 'node:assert/strict';
import test from 'node:test';
import {googleFixture} from './student-google-calendar-fixture.ts';
const path='/api/student-workspace/day',body={operation:'calendar-brief',day:'tomorrow',zone:'Asia/Tokyo'};
test('combined brief isolates students and preserves local data on failure or unlink',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const a=await f.connect('student-a','brief-a');await f.connect('student-b','brief-b');
 const get=async(actor:string,request:object=body)=>f.request(actor,path,'POST',request);
 const draft=await (await f.request('student-a',path,'POST',{text:'Remind me to pack notes tomorrow at 07:30 Asia/Tokyo',timeZone:'Asia/Tokyo'})).json() as {version:string};
 await f.request('student-a',path,'POST',{text:'confirm reminder',version:draft.version,timeZone:'Asia/Tokyo'});
 const res=await get('student-a');assert.equal(res.status,200);assert.equal(res.headers.get('Cache-Control'),'no-store');
 const first=await res.json() as {date:string;message:string;googleCalendar:{state:string;partial:boolean;events:{title:string}[]}};
 assert.match(first.message,/pack notes/);assert.doesNotMatch(first.message,/Seminar/);assert.equal(first.googleCalendar.state,'checked');assert.equal(first.googleCalendar.partial,true);assert.deepEqual(first.googleCalendar.events.map(e=>e.title),['Seminar brief-a']);
 assert.match(await (await get('student-b')).text(),/Seminar brief-b/);
 const calls=f.calls.length;assert.equal((await get('student-a',{...body,expectedDate:'2000-01-01'})).status,409);assert.equal(f.calls.length,calls);
 f.atEvents(async()=>{throw new Error('outage');});const failed=await (await get('student-a')).json() as typeof first;assert.equal(failed.googleCalendar.state,'unavailable');assert.match(failed.message,/pack notes/);
 f.atEvents(async()=>{assert.equal((await f.op('student-a',{operation:'disconnect',version:a.version})).status,200);});
 const revoked=await (await get('student-a')).text();assert.doesNotMatch(revoked,/Seminar|checkedAt/);assert.match(revoked,/unavailable/);
 assert.match(await (await get('student-a')).text(),/disconnected/);
});
test('crossing midnight suppresses the old date and events',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a']);await f.connect('student-a','brief-a');
 const actual=Date.now;let now=new Date().setUTCHours(23,59,59,999);Date.now=()=>now;t.after(()=>{Date.now=actual;});
 f.atEvents(async()=>{now++;});const res=await f.request('student-a',path,'POST',{operation:'calendar-brief',day:'today',zone:'UTC'});
 assert.equal(res.status,409);assert.doesNotMatch(await res.text(),/Seminar|checkedAt/);
});
