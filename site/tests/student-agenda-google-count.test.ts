import assert from 'node:assert/strict';
import test from 'node:test';
import {googleFixture} from './student-google-calendar-fixture.ts';

test('the agenda Calendar count is scoped, title-free, and skips cancelled events',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a']);
 const {studentGoogleDayCount}=await import('../lib/oron/student-google-calendar');
 const {studentWorkspace}=await import('../lib/oron/student-workspace');
 const linked=await f.connect('student-a','agenda-count-account',{short:true});
 const workspace=await studentWorkspace('student-a');
 assert.equal(workspace.mode,'student');if(workspace.mode!=='student')return;
 f.calls.length=0;
 const date=new Date().toISOString().slice(0,10);
 const result=await studentGoogleDayCount(workspace.grant,linked.version,'today','UTC',date,AbortSignal.timeout(1_000));
 assert.deepEqual(Object.keys(result).sort(),['checkedAt','count','date','partial']);
 assert.equal(result.date,date);assert.equal(result.count,1);assert.equal(result.partial,true);
 assert.ok(result.checkedAt<=Date.now());
 assert.equal(f.calls.filter(call=>call.path.endsWith('/events')).length,1);
 assert.ok(f.calls.some(call=>call.path==='oauth2.googleapis.com/token'));
 assert.ok(f.calls.some(call=>call.path==='openidconnect.googleapis.com/v1/userinfo'));
});
