import assert from 'node:assert/strict';
import test from 'node:test';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import type {StudentNotificationPreferences} from '../lib/oron/student-notification-preferences.ts';
const {studentNotificationPolicy,studentQuietUntil}=await import('../lib/oron/student-notification-preferences.ts');
const {studentWorkspace,updateStudentAccess}=await import('../lib/oron/student-workspace.ts');

const api='/api/student-workspace/notification-preferences';
const initial={version:null,grantVersion:null,timeZone:null,quietHours:{start:'22:00',end:'07:00'}};
const custom={...initial,timeZone:'America/New_York',quietHours:{start:'12:15',end:'13:45'}};
test('private preference API validates fields, isolates students, binds authorization, seals settings and guards pending sends',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 async function call(actor:string|null,input?:object,origin?:string){
  const r=await f.request(actor,api,input?'POST':'GET',input,origin);return {status:r.status,view:await r.json() as StudentNotificationPreferences};
 }
 for(const actor of [null,'private-owner','outsider'])assert.equal((await call(actor)).status,actor?404:401);
 const a=await studentWorkspace('student-a');assert.ok(a.mode==='student');
 const before=await studentNotificationPolicy(a.grant,'Asia/Tokyo');assert.equal(before.updatedAt,null);assert.equal(before.timeZone,'Asia/Tokyo');
 assert.deepEqual((await call('student-a')).view,initial);
 for(const bad of [{...custom,timeZone:'Mars/London'},{...custom,timeZone:'+04:00'},{...custom,quietHours:{start:'24:00',end:'12:00'}},{...custom,timeZone:''}])assert.equal((await call('student-a',bad)).status,400);
 assert.equal((await call('student-a',custom,'https://other.test')).status,403);
 const saved=await call('student-a',custom);assert.equal(saved.status,200);assert.ok(saved.view.version);assert.deepEqual(saved.view.quietHours,custom.quietHours);
 assert.deepEqual((await call('student-b')).view,initial);assert.deepEqual((await call('student-a',custom)).view,saved.view);
 assert.equal((await call('student-a',{...custom,timeZone:'Europe/London'})).status,409);
 const policy=await studentNotificationPolicy(a.grant,'Asia/Tokyo');assert.equal(policy.timeZone,custom.timeZone);assert.ok(Number(policy.updatedAt)>0);
 const row=f.sqlite.prepare("SELECT value FROM keys WHERE key LIKE 'student-delivery-preferences:%'").get()!;
 assert.doesNotMatch(String(row.value),/America|New_York|12:15|13:45/);
 const matches=(p:typeof policy)=>!!f.sqlite.prepare('SELECT 1 WHERE 1=1'+p.guard.sql).get(...p.guard.bindings);
 assert.equal(matches(before),false);assert.equal(matches(policy),true);
 f.allowDelivery(['student-b']);assert.equal((await call('student-a',saved.view)).status,404);
 f.allowDelivery(['student-a','student-b']);
 assert.ok(await updateStudentAccess('private-owner','student-a',false,null));
 assert.equal((await call('student-a')).status,404);await assert.rejects(studentNotificationPolicy(a.grant),/unavailable/);
 const revoked=String(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get('student-workspace-access:'+a.grant.scope)!.value);
 assert.ok(await updateStudentAccess('private-owner','student-a',true,revoked));
 assert.equal((await call('student-a',saved.view)).status,409);
 const latest=(await call('student-a')).view;
 assert.deepEqual(latest.quietHours,custom.quietHours);assert.notEqual(latest.grantVersion,saved.view.grantVersion);
 const reset=await call('student-a',{...latest,timeZone:null,quietHours:{start:'08:00',end:'08:00'}});
 assert.equal(reset.status,200);assert.equal(matches(policy),false);assert.equal(f.sends.length,0);
});

test('simultaneous preference edits cannot supersede the winning change and a withdrawn grant during save does not write',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const access=await studentWorkspace('student-a');assert.ok(access.mode==='student');
 const responses=await Promise.all([custom,{...custom,timeZone:'Asia/Tokyo'}].map(body=>f.request('student-a',api,'POST',body)));
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 const prior=(await (await f.request('student-a',api)).json()) as StudentNotificationPreferences;
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{
  f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('student-workspace-access:'+access.grant.scope,'revoked:'+crypto.randomUUID(),Date.now());
 });
 const denied=await f.request('student-a',api,'POST',{...prior,timeZone:'Europe/London'});assert.equal(denied.status,404);
 const dbrow=f.sqlite.prepare("SELECT value FROM keys WHERE key LIKE 'student-delivery-preferences:%'").get()!;
 assert.equal(JSON.parse(String(dbrow.value)).version,prior.version);assert.equal(f.sends.length,0);
});

test('wrapping, same-day and disabled quiet windows use the selected delivery timezone independently of schedule time',()=>{
 const expected=(utc:string,z:string,start:string,end:string,eligible:string|null)=>{
  assert.equal(studentQuietUntil(Date.parse(utc),{timeZone:z,quietHours:{start,end}}),eligible?Date.parse(eligible):null,[utc,z,start,end].join(' '));
 };
 expected('2026-11-26T04:00Z','America/New_York','22:00','07:00','2026-11-26T12:00Z');
 expected('2026-11-26T04:00Z','Asia/Tokyo','22:00','07:00',null);
 expected('2026-11-26T13:00Z','Europe/London','12:15','13:45','2026-11-26T13:45Z');
 expected('2026-11-26T13:45Z','Europe/London','12:15','13:45',null);
 expected('2026-11-26T12:00Z','Europe/London','12:00','12:00',null);
 // At spring gaps, the first attainable non-quiet minute wins. In a fold, check each occurrence independently.
 expected('2026-03-29T00:45Z','Europe/London','00:30','01:30','2026-03-29T01:00Z');
 expected('2026-10-25T00:10Z','Europe/London','00:00','01:30','2026-10-25T00:30Z');
 expected('2026-10-25T01:10Z','Europe/London','00:00','01:30','2026-10-25T01:30Z');
 expected('2026-03-08T06:45Z','America/New_York','01:15','02:30','2026-03-08T07:00Z');
});
